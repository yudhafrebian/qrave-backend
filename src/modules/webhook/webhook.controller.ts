import type { Request, Response } from "express";
import * as service from "./webhook.service";

export const Notification =
  (gateway: string) => async (req: Request, res: Response) => {
    await service.handleNotification(gateway, {
      headers: req.headers,
      body: req.body,
      rawBody: req.rawBody,
      path: req.originalUrl.split("?")[0]!,
    });
    res.status(200).send({ success: true });
  };
