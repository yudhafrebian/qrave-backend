import type { BusinessRole, OutletRole, Role } from "../generated/prisma/enums";

declare global {
  namespace Express {
    interface Request {
      user?: { id: string; email: string; name: string; role: Role };
      business?: { id: string; role: BusinessRole };
      outlet?: {
        id: string;
        businessId: string;
        timezone: string;
        role: OutletRole | null;
      };
      rawBody?: Buffer;
    }
  }
}
