export { villaDocumentsRouter } from "./routes/villa-documents.routes.js";

// What other modules may use: deleting a villa removes its folder, and the files of what went with it, from disk.
export { removeStoredFiles, removeVillaDocuments } from "./service/remove-villa-documents.js";
