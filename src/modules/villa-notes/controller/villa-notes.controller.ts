import type { Request, Response } from "express";
import { actorOf, contextOf } from "../../../core/middleware/requestContext.js";
import { VillaNotesService } from "../service/villa-notes.service.js";
import type { CreateVillaNoteInput, UpdateVillaNoteInput } from "../validators/villa-notes.validators.js";

function villaIdOf(req: Request): string {
  return (req.validated.params as { villaId: string }).villaId;
}

function idOf(req: Request): string {
  return (req.validated.params as { id: string }).id;
}

export class VillaNotesController {
  constructor(private readonly service = new VillaNotesService()) {}

  list = async (req: Request, res: Response): Promise<void> => {
    const items = await this.service.list(villaIdOf(req), contextOf(req));
    res.status(200).json({ data: items });
  };

  create = async (req: Request, res: Response): Promise<void> => {
    const item = await this.service.create(
      actorOf(req),
      villaIdOf(req),
      req.body as CreateVillaNoteInput,
      contextOf(req),
    );
    res.status(201).json({ data: item });
  };

  update = async (req: Request, res: Response): Promise<void> => {
    const item = await this.service.update(
      actorOf(req),
      idOf(req),
      req.body as UpdateVillaNoteInput,
      contextOf(req),
    );
    res.status(200).json({ data: item });
  };

  remove = async (req: Request, res: Response): Promise<void> => {
    await this.service.remove(actorOf(req), idOf(req), contextOf(req));
    res.status(204).end();
  };
}
