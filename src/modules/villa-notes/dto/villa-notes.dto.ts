// An important note about a villa (the Important Notes section of the villa page). `createdBy` is who added it, null when
// that user was deleted since.
export type VillaNoteDto = {
  id: string;
  villaId: string;
  text: string;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
};
