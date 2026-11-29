import { Router, type IRouter } from "express";
import healthRouter from "./health";
import conversionsRouter from "./conversions";
import cookiesRouter from "./cookies";
import archiveRouter from "./archive";
import settingsRouter from "./settings";
import conversionGroupsRouter from "./conversion-groups";
import updatesRouter from "./updates";
import storageCleanupRouter from "./storage-cleanup";

const router: IRouter = Router();

router.use(healthRouter);
router.use(conversionsRouter);
router.use(cookiesRouter);
router.use(archiveRouter);
router.use(settingsRouter);
router.use(conversionGroupsRouter);
router.use(updatesRouter);
router.use(storageCleanupRouter);

export default router;
