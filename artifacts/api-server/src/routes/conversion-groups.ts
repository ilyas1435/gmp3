import { Router, type ErrorRequestHandler, type IRouter } from "express";
import { CreateConversionGroupBody, UpdateConversionGroupBody } from "@workspace/api-zod";
import { historyGroups, HistoryGroupError } from "../lib/history-groups";

const router: IRouter = Router();
router.get("/conversion-groups", async (_req, res) => {
  res.json(await historyGroups.list());
});
router.post("/conversion-groups", async (req, res) => {
  const parsed = CreateConversionGroupBody.strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide a name, a hex color and completed conversion IDs." });
    return;
  }
  res.status(201).json(await historyGroups.create(parsed.data));
});
router.patch("/conversion-groups/:id", async (req, res) => {
  const parsed = UpdateConversionGroupBody.strict().safeParse(req.body);
  if (!parsed.success || !Object.keys(parsed.data).length
    || parsed.data.removeConversionIds?.some((id) => !Number.isSafeInteger(id))) {
    res.status(400).json({ error: "Provide a valid group name, color or membership change." });
    return;
  }
  res.json(await historyGroups.update(String(req.params.id), parsed.data));
});
router.delete("/conversion-groups/:id", async (req, res) => {
  res.json(await historyGroups.remove(String(req.params.id)));
});
const groupErrors: ErrorRequestHandler = (error, _req, res, next) => {
  if (error instanceof HistoryGroupError) {
    res.status(error.status).json({ error: error.message });
  } else {
    next(error);
  }
};
router.use(groupErrors);
export default router;
