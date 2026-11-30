import { z } from "zod";
import { required } from "../../../shared/validation/fields.js";

const id = z.string(required).pipe(z.uuid({ error: "validation.idInvalid" }));

const text = z
  .string(required)
  .trim()
  .min(1, { error: "validation.villaNoteTextLength" })
  .max(2000, { error: "validation.villaNoteTextLength" });

export const villaNoteVillaParams = z.strictObject({ villaId: id });
export const villaNoteParams = z.strictObject({ id });

export const createVillaNoteSchema = z.strictObject({ text });
export const updateVillaNoteSchema = z.strictObject({ text });

export type CreateVillaNoteInput = z.output<typeof createVillaNoteSchema>;
export type UpdateVillaNoteInput = z.output<typeof updateVillaNoteSchema>;
