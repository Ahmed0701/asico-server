import type { VillaNoteDto } from "../dto/villa-notes.dto.js";
import type { VillaNoteRow } from "../repository/villa-notes.repository.js";

export function toVillaNoteDto(row: VillaNoteRow): VillaNoteDto {
  return {
    id: row.id,
    villaId: row.villa.id,
    text: row.text,
    createdBy: row.createdBy ? { id: row.createdBy.id, name: row.createdBy.name } : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// What the audit entry records.
export function toVillaNoteSnapshot(row: VillaNoteRow) {
  return {
    villaId: row.villa.id,
    villaNumber: row.villa.villaNumber,
    text: row.text,
  };
}
