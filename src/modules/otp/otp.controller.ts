import type { Request, Response } from "express";
import * as service from "./otp.service";

export const RequestOtp = async (req: Request, res: Response) => {
  await service.requestOtp(req.user!, req.body.purpose);
  res.status(204).send();
};
