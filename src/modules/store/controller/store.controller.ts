import type { Request, Response } from "express";
import { setVersionHeaders } from "../../../core/concurrency/version.js";
import { actorOf, contextOf } from "../../../core/middleware/requestContext.js";
import { StoreService } from "../service/store.service.js";
import type {
  CreateStoreCountInput,
  CreateStoreFactoryInput,
  CreateStoreSupplierInput,
  StoreReportQuery,
  UpdateStoreSupplierInput,
  UpdateStoreFactoryInput,
  CreateStoreItemNameInput,
  UpdateStoreItemNameInput,
  CreateStoreItemInput,
  CreateStoreMovementInput,
  ListStoreItemsQuery,
  ListStoreMovementsQuery,
  UpdateStoreItemInput,
} from "../validators/store.validators.js";

function idOf(req: Request): string {
  return (req.validated.params as { id: string }).id;
}

export class StoreController {
  constructor(private readonly service = new StoreService()) {}

  listItems = async (req: Request, res: Response): Promise<void> => {
    const { items, meta, summary } = await this.service.listItems(req.validated.query as ListStoreItemsQuery);
    res.status(200).json({ data: items, meta, summary });
  };

  options = async (_req: Request, res: Response): Promise<void> => {
    res.status(200).json({ data: await this.service.options() });
  };

  getItem = async (req: Request, res: Response): Promise<void> => {
    const item = await this.service.getItem(idOf(req), contextOf(req));
    setVersionHeaders(res, item.version);
    res.status(200).json({ data: item });
  };

  createItem = async (req: Request, res: Response): Promise<void> => {
    const item = await this.service.createItem(
      actorOf(req),
      req.body as CreateStoreItemInput,
      contextOf(req),
    );
    setVersionHeaders(res, item.version);
    res.status(201).json({ data: item });
  };

  updateItem = async (req: Request, res: Response): Promise<void> => {
    const item = await this.service.updateItem(
      actorOf(req),
      idOf(req),
      req.body as UpdateStoreItemInput,
      contextOf(req),
      req.expectedVersion,
    );
    setVersionHeaders(res, item.version);
    res.status(200).json({ data: item });
  };

  removeItem = async (req: Request, res: Response): Promise<void> => {
    await this.service.removeItem(actorOf(req), idOf(req), contextOf(req), req.expectedVersion);
    res.status(204).end();
  };

  warehouses = async (_req: Request, res: Response): Promise<void> => {
    res.status(200).json({ data: await this.service.warehouses() });
  };

  listItemNames = async (_req: Request, res: Response): Promise<void> => {
    res.status(200).json({ data: await this.service.listItemNames() });
  };

  createItemName = async (req: Request, res: Response): Promise<void> => {
    const name = await this.service.createItemName(
      actorOf(req),
      req.body as CreateStoreItemNameInput,
      contextOf(req),
    );
    res.status(201).json({ data: name });
  };

  updateItemName = async (req: Request, res: Response): Promise<void> => {
    const entry = await this.service.updateItemName(
      actorOf(req),
      idOf(req),
      req.body as UpdateStoreItemNameInput,
      contextOf(req),
    );
    res.status(200).json({ data: entry });
  };

  removeItemName = async (req: Request, res: Response): Promise<void> => {
    await this.service.removeItemName(actorOf(req), idOf(req), contextOf(req));
    res.status(204).end();
  };

  villaValue = async (req: Request, res: Response): Promise<void> => {
    const { villaId } = req.validated.params as { villaId: string };
    res.status(200).json({ data: await this.service.villaIssueValue(villaId) });
  };

  usageByItem = async (req: Request, res: Response): Promise<void> => {
    const query = req.validated.query as StoreReportQuery;
    res.status(200).json({ data: await this.service.usageByItem(query) });
  };

  usageByVilla = async (req: Request, res: Response): Promise<void> => {
    const query = req.validated.query as StoreReportQuery;
    res.status(200).json({ data: await this.service.usageByVilla(query) });
  };

  listSuppliers = async (_req: Request, res: Response): Promise<void> => {
    res.status(200).json({ data: await this.service.listSuppliers() });
  };

  createSupplier = async (req: Request, res: Response): Promise<void> => {
    const supplier = await this.service.createSupplier(
      actorOf(req),
      req.body as CreateStoreSupplierInput,
      contextOf(req),
    );
    res.status(201).json({ data: supplier });
  };

  updateSupplier = async (req: Request, res: Response): Promise<void> => {
    const supplier = await this.service.updateSupplier(
      actorOf(req),
      idOf(req),
      req.body as UpdateStoreSupplierInput,
      contextOf(req),
    );
    res.status(200).json({ data: supplier });
  };

  removeSupplier = async (req: Request, res: Response): Promise<void> => {
    await this.service.removeSupplier(actorOf(req), idOf(req), contextOf(req));
    res.status(204).end();
  };

  listFactories = async (_req: Request, res: Response): Promise<void> => {
    res.status(200).json({ data: await this.service.listFactories() });
  };

  createFactory = async (req: Request, res: Response): Promise<void> => {
    const factory = await this.service.createFactory(
      actorOf(req),
      req.body as CreateStoreFactoryInput,
      contextOf(req),
    );
    res.status(201).json({ data: factory });
  };

  renameFactory = async (req: Request, res: Response): Promise<void> => {
    const factory = await this.service.renameFactory(
      actorOf(req),
      idOf(req),
      req.body as UpdateStoreFactoryInput,
      contextOf(req),
    );
    res.status(200).json({ data: factory });
  };

  removeFactory = async (req: Request, res: Response): Promise<void> => {
    await this.service.removeFactory(actorOf(req), idOf(req), contextOf(req));
    res.status(204).end();
  };

  listMovements = async (req: Request, res: Response): Promise<void> => {
    const { items, meta } = await this.service.listMovements(req.validated.query as ListStoreMovementsQuery);
    res.status(200).json({ data: items, meta });
  };

  move = async (req: Request, res: Response): Promise<void> => {
    const movement = await this.service.move(
      actorOf(req),
      req.body as CreateStoreMovementInput,
      contextOf(req),
    );
    res.status(201).json({ data: movement });
  };

  count = async (req: Request, res: Response): Promise<void> => {
    const result = await this.service.count(actorOf(req), req.body as CreateStoreCountInput, contextOf(req));
    res.status(201).json({ data: result });
  };

  undoMovement = async (req: Request, res: Response): Promise<void> => {
    await this.service.undoMovement(actorOf(req), idOf(req), contextOf(req));
    res.status(204).end();
  };
}
